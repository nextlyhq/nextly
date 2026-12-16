/**
 * Webhook probes — an e2e fixture, registered only when
 * `NEXTLY_E2E_STYLE_FIXTURE=1`.
 *
 * The browser test of an endpoint disabled after failing counts the events
 * it missed exactly. A production e2e run has two spec files at once on one
 * database, and every other spec writes posts and pages, so an endpoint
 * limited to a collection only that test writes counts only its own events.
 */
import { defineCollection, text } from "nextly/config";

export const WebhookProbes = defineCollection({
  slug: "webhook-probes",
  labels: { singular: "Webhook probe", plural: "Webhook probes" },
  fields: [text({ name: "title", label: "Title", required: true })],
});
