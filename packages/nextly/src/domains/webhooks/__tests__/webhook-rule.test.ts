/**
 * The webhook rule of a site's environment, as delivery and the endpoint
 * reads ask it: what each environment sends, the reason a delivery it keeps
 * from being sent records, and the staging switch only a staging site has.
 */
import { describe, expect, it } from "vitest";

import { safetyDefaultsFor } from "../../environments/defaults";
import type { SiteEnvironment } from "../../environments/environments";
import {
  hasStagingSwitch,
  notSentReason,
  stagingSwitchView,
  switchedOnAsStored,
  webhookRuleOf,
  type WebhookRule,
} from "../delivery-policy";

/** The rule an environment's own defaults give. */
function ruleOf(environment: SiteEnvironment): WebhookRule {
  return webhookRuleOf({
    environment,
    defaults: safetyDefaultsFor(environment),
  });
}

describe("the webhook rule of a site's environment", () => {
  it("reads each environment's webhook default, naming the environment", () => {
    expect(ruleOf("local")).toEqual({ environment: "local", route: "off" });
    expect(ruleOf("staging")).toEqual({
      environment: "staging",
      route: "one-by-one",
    });
    expect(ruleOf("production")).toEqual({
      environment: "production",
      route: "normal",
    });
  });

  it("follows a default the site changed, not the environment's name", () => {
    // A staging site whose config sends every webhook has no switch to ask.
    const changed = webhookRuleOf({
      environment: "staging",
      defaults: { ...safetyDefaultsFor("staging"), webhooks: "normal" },
    });
    expect(changed).toEqual({ environment: "staging", route: "normal" });
    expect(notSentReason(changed, false)).toBeNull();
    expect(hasStagingSwitch(changed)).toBe(false);
  });
});

describe("why a delivery is not sent", () => {
  it("sends every delivery on production, switched on or not", () => {
    expect(notSentReason(ruleOf("production"), false)).toBeNull();
    expect(notSentReason(ruleOf("production"), true)).toBeNull();
  });

  it("sends none on a local site, even one whose switch a copy brought on", () => {
    const reason = "Not sent: webhooks are off on local sites";
    expect(notSentReason(ruleOf("local"), false)).toBe(reason);
    expect(notSentReason(ruleOf("local"), true)).toBe(reason);
  });

  it("sends on a staging site only what was switched on for it", () => {
    expect(notSentReason(ruleOf("staging"), true)).toBeNull();
    expect(notSentReason(ruleOf("staging"), false)).toBe(
      "Not sent: “Send from this staging site” is off for this webhook"
    );
  });

  it("names the environment where a site's config turns every webhook off", () => {
    expect(notSentReason({ environment: "staging", route: "off" }, true)).toBe(
      "Not sent: webhooks are off on staging sites"
    );
  });
});

describe("the staging switch", () => {
  it("exists only where webhooks are switched on one by one", () => {
    expect(hasStagingSwitch(ruleOf("staging"))).toBe(true);
    expect(hasStagingSwitch(ruleOf("local"))).toBe(false);
    expect(hasStagingSwitch(ruleOf("production"))).toBe(false);
  });

  it("reads on only as each dialect stores on: true, or 1 on SQLite", () => {
    expect(switchedOnAsStored(true)).toBe(true);
    expect(switchedOnAsStored(1)).toBe(true);
    for (const stored of [false, 0, null, undefined, "1", "true"]) {
      expect(switchedOnAsStored(stored)).toBe(false);
    }
  });

  it("is shown as stored on a staging site, and as none elsewhere", () => {
    expect(stagingSwitchView(ruleOf("staging"), 1)).toBe(true);
    expect(stagingSwitchView(ruleOf("staging"), false)).toBe(false);
    // A production site has no switch, whatever a row holds.
    expect(stagingSwitchView(ruleOf("production"), true)).toBeNull();
    expect(stagingSwitchView(ruleOf("local"), true)).toBeNull();
    // Nor does a site with no rule: one that sends as addressed.
    expect(stagingSwitchView(undefined, true)).toBeNull();
  });
});
