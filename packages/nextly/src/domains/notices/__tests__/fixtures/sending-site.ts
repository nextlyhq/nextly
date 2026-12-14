/**
 * A site that sends email, for a suite whose cases are about what a person
 * may choose there: on a site that cannot send email a critical kind is
 * always in the app, so the same choices read and save otherwise.
 *
 * A plugin contributes a mail provider that accepts every message and sends
 * it nowhere, and `sendEmailFrom` stores one of that type as the site's
 * default, as an admin would in the email settings. Core's email service
 * then answers that it is configured, which is what the site asks.
 */
import {
  definePlugin,
  type PluginDefinition,
} from "../../../../plugins/plugin-context";
import type { TestNextly } from "../../../../plugins/test-nextly";
import { defineEmailProvider } from "../../../email/provider-definition";
import { siteSendsEmail } from "../../site-sends-email";

/** This fixture's provider type, apart from every other test file's. */
const ACCEPTING = "accepting-sending-site";

const accepting = defineEmailProvider<Record<string, never>>({
  type: ACCEPTING,
  label: "Accepting",
  configFields: [],
  parseConfig: () => ({}),
  createAdapter: () => ({
    send: async () => ({ success: true, messageId: "accepted" }),
  }),
});

/** The plugin to boot with, so the provider's type can be stored. */
export const SENDING_MAILER: PluginDefinition = definePlugin({
  name: "test-sending-site-mailer",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: { emailProviders: [accepting] },
} as never);

/**
 * Store the accepting provider as the site's default on an instance booted
 * with {@link SENDING_MAILER}, and confirm the site now says it sends email,
 * by the same question the settings ask, so a case never runs on a site it
 * only believes sends email.
 */
export async function sendEmailFrom(t: TestNextly): Promise<void> {
  await t.nextly.emailProviders.create({
    data: {
      name: "Accepting",
      type: ACCEPTING,
      fromEmail: "provider@example.com",
      configuration: {},
      isDefault: true,
    },
  });
  if (!(await siteSendsEmail())) {
    throw new Error("The site still says it cannot send email.");
  }
}
