/**
 * `nextly email test` and `nextly email templates list`: whether the site can
 * send email, and which templates it sends.
 *
 * `email test` sends one email, to the person's own address or to the one
 * address `--to` names, never to more than one: a list in any spelling is
 * refused before anything is sent. A site with no email provider configured
 * is told so, and nothing is sent: without one, a send goes to the log and
 * reports success, which is the answer a test must never give. It needs what
 * the providers screen's own test send needs (`create-email-providers`), and
 * reaches outside the site, so a dry run names the address and sends nothing.
 *
 * `email templates list` lists the site's templates, newest first, as the
 * templates screen lists them; it needs `read-email-templates`.
 *
 * @module operations/core/email
 * @experimental
 */
import { z } from "zod";

import { NextlyError } from "../../../errors/nextly-error";
import { defineOperation, type OperationDefinition } from "../../definition";
import { siteNextly } from "../site-nextly";

const TEST_INPUT = z
  .object({
    /** One address; your own where none is given. */
    to: z.string().min(1).optional(),
  })
  .strict();

const TEST_OUTPUT = z.object({
  /** The mailbox that received it: the address asked, unless the site's email rule sent it elsewhere. */
  to: z.string(),
  /** The provider's id for the message, where it gave one. */
  messageId: z.string().nullable(),
  /** Kept unsent, as a held site keeps every email. */
  held: z.boolean(),
  /**
   * How the site's environment sends email, where otherwise than as
   * addressed: `log` (written to the log, on a local site) or `catch-all`
   * (sent to one address, on a staging site); null where it sends as
   * addressed.
   */
  route: z.enum(["log", "catch-all"]).nullable(),
});

/** How many templates a list reads: every template a site keeps fits in one read. */
const TEMPLATES_MOST = 500;

const TEMPLATES_INPUT = z.object({}).strict();

const TEMPLATE = z.object({
  slug: z.string(),
  name: z.string(),
  subject: z.string(),
  /** Whether sends that name it use it. */
  active: z.boolean(),
});

const TEMPLATES_OUTPUT = z.object({ items: z.array(TEMPLATE) });

const emailTestOperation = defineOperation({
  id: "email.test",
  version: 1,
  command: ["email", "test"],
  aliases: [],
  summary: "Send one test email, to you or to one address",
  description:
    "Sends one test email through the site's email provider, to your own address, or to the one address --to names. Never to more than one: a list of addresses is refused and nothing is sent. Where no provider is configured it says so and sends nothing, rather than reporting a send that only reached the log. Needs create-email-providers, as the providers screen's test send does. A dry run names the address and sends nothing.",
  input: TEST_INPUT,
  output: TEST_OUTPUT,
  level: "change",
  effects: {
    destroys: false,
    // Each run sends another email.
    idempotent: false,
    // An email leaves the site.
    outside: true,
    spendsAi: false,
  },
  doors: ["local", "site"],
  permission: { kind: "permission", name: "create-email-providers" },
  dryRun: true,
  long: false,
  examples: [
    { summary: "To your own address", input: {} },
    { summary: "To one address", input: { to: "dana@example.com" } },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  plan: (_context, input) =>
    Promise.resolve({
      // The address is resolved only by the send itself: a plan reads, and
      // reading another person's address is not this command's to do.
      steps: [
        input.to === undefined
          ? "Send one test email to your own address."
          : `Send one test email to ${input.to}.`,
      ],
      triggers: [],
      target: { to: input.to ?? null },
      summary: {
        action: "Send",
        count: 1,
        unit: { one: "test email", other: "test emails" },
        detail: input.to ?? "to your own address",
      },
    }),
  run: async (context, input) => {
    const sent = await siteNextly(context, "email.test").email.sendTest(
      input.to === undefined ? {} : { to: input.to }
    );
    // A send the provider did not take fails the run, saying why: a test
    // that reports success for an email that never left is worse than none.
    if (!sent.success) {
      throw NextlyError.externalService({
        publicMessage: `The test email to ${sent.to} was not sent: ${sent.error ?? "the provider did not take it."}`,
        logContext: { reason: "test-email-not-sent" },
      });
    }
    const route = sent.rule?.route;
    return {
      to: sent.to,
      messageId: sent.messageId ?? null,
      held: sent.held === true,
      route: route === "log" || route === "catch-all" ? route : null,
    };
  },
  text: result => [
    result.held
      ? `The test email to ${result.to} was kept unsent: this site is held, so it sends no email.`
      : result.route === "log"
        ? "The test email was written to the log, not sent: this site sends no email as it is local."
        : result.route === "catch-all"
          ? `The test email was sent to the catch-all address ${result.to}, as every email from this site is.`
          : `Sent one test email to ${result.to}.`,
  ],
});

const emailTemplatesListOperation = defineOperation({
  id: "email.templates.list",
  version: 1,
  command: ["email", "templates", "list"],
  aliases: [],
  summary: "List the site's email templates",
  description:
    "Lists the site's email templates, newest first, as the templates screen lists them: each one's slug, name, subject and whether it is active. Reads only; needs read-email-templates.",
  input: TEMPLATES_INPUT,
  output: TEMPLATES_OUTPUT,
  level: "read",
  effects: {
    destroys: false,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  doors: ["local", "site"],
  permission: { kind: "permission", name: "read-email-templates" },
  dryRun: false,
  long: false,
  examples: [{ summary: "Every template", input: {} }],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async context => {
    const found = await siteNextly(
      context,
      "email.templates.list"
    ).emailTemplates.find({ limit: TEMPLATES_MOST });
    return {
      items: found.items.map(template => ({
        slug: template.slug,
        name: template.name,
        subject: template.subject,
        active: template.isActive,
      })),
    };
  },
  text: result =>
    result.items.length === 0
      ? ["The site has no email templates."]
      : result.items.map(
          template =>
            `${template.slug}: ${template.name}${template.active ? "" : " (inactive)"}`
        ),
});

/** The operations on the site's email. */
export const EMAIL_OPERATIONS: readonly OperationDefinition[] = [
  emailTestOperation,
  emailTemplatesListOperation,
];
