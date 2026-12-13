/**
 * What the provider setup says when a check or a test send fails, by what to
 * check, and what it says when one is accepted.
 *
 * @module components/features/email-hub/sending/setup-copy
 */

import type {
  EmailRule,
  EmailSetupCategory,
} from "@admin/services/emailProviderApi";

/** A failure explained: what happened, and what to check. */
export interface SetupExplanation {
  title: string;
  check: string;
}

/**
 * Explain a failed check or test send.
 *
 * @param provider - the provider's label, such as "Resend"
 * @param context - the addresses involved, where the sentence names them
 */
export function explainSetupFailure(
  setup: EmailSetupCategory | undefined,
  provider: string,
  context: { from?: string; to?: string } = {}
): SetupExplanation {
  switch (setup) {
    case "credentials":
      return {
        title: `${provider} refused the sign-in.`,
        check:
          "Check the API key, or the username and password. Google Workspace and Microsoft 365 need an app password, not your usual one.",
      };
    case "sender":
      return {
        title: context.from
          ? `${provider} won't send from ${context.from}.`
          : `${provider} won't send from this address.`,
        check: `Check that the From address uses a domain verified with ${provider}.`,
      };
    case "recipient":
      return {
        title: context.to
          ? `${provider} refused ${context.to}.`
          : `${provider} refused the address.`,
        check:
          "A test goes to your own address. Check it on your account, and whether the provider is blocking it, such as after an earlier bounce.",
      };
    case "rate-limited":
      return {
        title: `${provider} is limiting how much is sent right now.`,
        check: "Wait a minute, then send again.",
      };
    case "connect":
      return {
        title: `Nextly couldn't reach ${provider}.`,
        check:
          "Check the host and port, and that this server can reach the internet.",
      };
    default:
      return {
        title: `${provider} didn't accept the test.`,
        check: "The reason is in the server log.",
      };
  }
}

/**
 * Where every email goes by the site's environment, in one sentence ("This
 * is a staging site: email goes to qa@harborcafe.com."), or null where email
 * is sent as addressed or the rule isn't known. `sends: false` says the test
 * inbox waits for a provider that sends, as the default sender stands. The one wording every email
 * screen shows, so the Sending page and a test never say it two ways.
 */
export function emailRuleSentence(
  rule: EmailRule | null | undefined,
  { sends = true }: { sends?: boolean } = {}
): string | null {
  if (!rule || rule.route === "normal") return null;
  const site = `This is a ${rule.environment} site`;
  if (rule.route === "catch-all") {
    // The test inbox is reached only through a provider that sends.
    return sends
      ? `${site}: email goes to ${rule.address}.`
      : `${site}: email goes to ${rule.address} once a provider that sends is the default.`;
  }
  // Staging writes to the log only while no test inbox is set.
  return rule.environment === "staging"
    ? `${site}: email is written to the log until a test inbox is set.`
    : `${site}: email is written to the log.`;
}

/**
 * What an accepted test send says. Accepted, not delivered: the provider took
 * the email, and only the inbox can say it arrived. Under a rule that sends
 * every email to the test inbox, that is where it went, naming the person.
 */
export function acceptedTest(
  provider: string,
  to: string,
  rule?: EmailRule
): SetupExplanation {
  const sentence = emailRuleSentence(rule);
  return {
    title: `${provider} accepted the test email.`,
    check:
      rule?.route === "catch-all" && sentence !== null
        ? `${sentence} Check that inbox for the test, which names you as who it was meant for; it can take a minute.`
        : `Check ${to}; it can take a minute. Not there after a few minutes? Look in spam.`,
  };
}

/**
 * What a test through the Log provider says: logged, never sent. Under a
 * rule that writes every email to the log, it says that rule.
 */
export function loggedTest(rule?: EmailRule): SetupExplanation {
  const sentence = emailRuleSentence(rule);
  if (rule?.route === "log" && sentence !== null) {
    return {
      title: "The test email was written to the log, not sent.",
      check: `${sentence} Look in the terminal where the site runs, or in your host's log viewer.`,
    };
  }
  return {
    title: "The test email was logged, not sent.",
    check:
      "Log writes each email to the server log instead of delivering it. Look in the terminal where the site runs, or in your host's log viewer.",
  };
}

/** The Log provider's type: it delivers nothing. */
export const LOG_PROVIDER_TYPE = "log";
