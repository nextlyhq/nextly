/**
 * What a send route tells its caller about the send it just made.
 *
 * One sentence for both send routes, so the raw and the template route cannot
 * describe the same outcome differently. A send is synchronous: when the route
 * answers, the provider has accepted the message or the send has failed.
 *
 * @module domains/email/send-outcome
 */

/** What a send route says of a send the held site kept unsent. */
const HELD_SEND_MESSAGE = "This site is held, so the email was kept, unsent.";

/**
 * The message a send route answers with, for a send that did or did not
 * succeed, or that a held site kept unsent.
 */
export function sendOutcomeMessage(success: boolean, held = false): string {
  if (held) return HELD_SEND_MESSAGE;
  return success ? "Email sent." : "Email could not be sent.";
}
