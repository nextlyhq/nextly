/**
 * Whether the site sends email at all: the one answer for every place that
 * asks, so a person's settings and the code that queues an email never
 * disagree about it.
 *
 * @module domains/notices/site-sends-email
 */
import { container } from "../../di/container";
import type { EmailService } from "../email/services/email-service";

/**
 * Whether the site can send email: core's email service registered, and a
 * provider set up for it. Only the yes or no; never which provider.
 */
export async function siteSendsEmail(): Promise<boolean> {
  if (!container.has("emailService")) return false;
  return container.get<EmailService>("emailService").isConfigured();
}
