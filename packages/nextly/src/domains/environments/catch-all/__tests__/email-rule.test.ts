/**
 * The email rule in effect: the environment's email default, with the
 * catch-all address where that default needs one. Local writes to the log,
 * staging sends to its address or writes to the log without one, production
 * sends as addressed. The running site's rule asks the environment service,
 * reads the address only where it is used, and reads it at every ask.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { safetyDefaultsFor } from "../../defaults";
import type { SiteEnvironment } from "../../environments";

const site = vi.hoisted(() => ({
  environment: "local" as SiteEnvironment,
  address: null as unknown,
  reads: 0,
}));

vi.mock("../../current", async () => {
  const { safetyDefaultsFor: defaults } = await import("../../defaults");
  return {
    currentSiteEnvironment: () =>
      Promise.resolve({
        environment: site.environment,
        defaults: defaults(site.environment),
      }),
  };
});

vi.mock("../../../../di/service-access", () => ({
  getService: (name: string) => {
    if (name !== "metaService") throw new Error(`no ${name}`);
    return {
      get: () => {
        site.reads += 1;
        return Promise.resolve(site.address);
      },
    };
  },
}));

import { emailRuleOf, ruleNamedBy, siteEmailRule } from "../email-rule";

const state = (environment: SiteEnvironment) => ({
  environment,
  defaults: safetyDefaultsFor(environment),
});

describe("the email rule of an environment", () => {
  it("writes to the log on local, whatever address is set", () => {
    expect(emailRuleOf(state("local"), "qa@harborcafe.com")).toEqual({
      environment: "local",
      route: "log",
    });
  });

  it("sends to the catch-all address on staging", () => {
    expect(emailRuleOf(state("staging"), "qa@harborcafe.com")).toEqual({
      environment: "staging",
      route: "catch-all",
      address: "qa@harborcafe.com",
    });
  });

  it("writes to the log on staging with no catch-all address", () => {
    expect(emailRuleOf(state("staging"), null)).toEqual({
      environment: "staging",
      route: "log",
    });
  });

  it("sends as addressed on production, whatever address is set", () => {
    expect(emailRuleOf(state("production"), "qa@harborcafe.com")).toEqual({
      environment: "production",
      route: "normal",
    });
  });
});

describe("the running site's email rule", () => {
  beforeEach(() => {
    site.reads = 0;
    site.address = null;
  });

  it("is staging's catch-all address as stored now, read at each ask", async () => {
    site.environment = "staging";
    expect(await siteEmailRule.now()).toEqual({
      environment: "staging",
      route: "log",
    });
    site.address = { address: "qa@harborcafe.com" };
    expect(await siteEmailRule.now()).toEqual({
      environment: "staging",
      route: "catch-all",
      address: "qa@harborcafe.com",
    });
    expect(site.reads).toBe(2);
  });

  it.each(["local", "production"] as const)(
    "reads no address on %s, which doesn't use one",
    async environment => {
      site.environment = environment;
      site.address = { address: "qa@harborcafe.com" };
      expect((await siteEmailRule.now()).route).not.toBe("catch-all");
      expect(site.reads).toBe(0);
    }
  );
});

describe("the rule an answer names", () => {
  it("is named where it sends otherwise than as addressed", () => {
    const local = emailRuleOf(state("local"), null);
    expect(ruleNamedBy(local)).toEqual({ rule: local });
  });

  it("is not named where it sends as addressed, or where none was asked", () => {
    expect(ruleNamedBy(emailRuleOf(state("production"), null))).toEqual({});
    expect(ruleNamedBy(undefined)).toEqual({});
  });
});
