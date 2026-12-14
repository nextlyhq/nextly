/**
 * Where the running site's email goes: the email rule in effect, from the
 * environment's email default (`defaults`) and the catch-all address
 * (`store`).
 *
 * - `normal`: as addressed;
 * - `log`: written to the log, to nobody, whatever provider is set up;
 * - `catch-all`: to the one catch-all address, through the provider that
 *   would have sent it, with the intended recipients named in the message.
 *
 * On a staging site with no catch-all address the rule is `log`. Email asks
 * here, through the environment service, in front of every send; it never
 * reads the process's variables itself. Read fresh at each ask, so a changed
 * address applies to the next email.
 *
 * @module domains/environments/catch-all/email-rule
 * @experimental
 */

import { getService } from "../../../di/service-access";
import type { EmailDefault } from "../defaults";
import type { SiteEnvironment } from "../environments";
import type { SiteEnvironmentState } from "../service";

import { readCatchAllAddress } from "./store";

/** The email rule in effect, and the environment it is in effect for. @experimental */
export type EmailRule =
  | {
      readonly environment: SiteEnvironment;
      readonly route: Exclude<EmailDefault, "catch-all">;
    }
  | {
      readonly environment: SiteEnvironment;
      readonly route: "catch-all";
      /** The one address every email goes to. */
      readonly address: string;
    };

/**
 * The rule for a site in `state`, with `address` as its catch-all address
 * (null for none). Pure.
 *
 * @experimental
 */
export function emailRuleOf(
  state: Pick<SiteEnvironmentState, "environment" | "defaults">,
  address: string | null
): EmailRule {
  const { environment } = state;
  const route = state.defaults.email;
  if (route !== "catch-all") return { environment, route };
  return address === null
    ? { environment, route: "log" }
    : { environment, route, address };
}

/**
 * `{ rule }` for an answer that says which rule a send followed, where the
 * rule sends otherwise than as addressed; nothing where it sends as
 * addressed, so a production site's answers stay as they were.
 *
 * @experimental
 */
export function ruleNamedBy(rule: EmailRule | undefined): {
  rule?: EmailRule;
} {
  return rule !== undefined && rule.route !== "normal" ? { rule } : {};
}

/**
 * The email rule a sender asks in front of each send. A failure to decide
 * reaches the sender, which then sends nothing.
 *
 * @experimental
 */
export interface EmailRuleSource {
  now(): Promise<EmailRule>;
}

/** The running site's rule: the environment service's answer and the stored address. */
async function siteEmailRuleNow(): Promise<EmailRule> {
  // Loaded on the first ask, as every reader of the environment service
  // loads it, so a module that imports this one does not load the start.
  const { currentSiteEnvironment } = await import("../current");
  const state = await currentSiteEnvironment();
  // The address is read only where the rule uses it.
  const address =
    state.defaults.email === "catch-all"
      ? await readCatchAllAddress(getService("metaService"))
      : null;
  return emailRuleOf(state, address);
}

/**
 * The running site's email rule, as core's senders are given it.
 *
 * @experimental
 */
export const siteEmailRule: EmailRuleSource = Object.freeze({
  now: siteEmailRuleNow,
});
