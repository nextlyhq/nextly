/**
 * Summary stories — an e2e fixture, registered only when
 * `NEXTLY_E2E_STYLE_FIXTURE=1`.
 *
 * A collection with drafts, a Page Builder field and a second required field,
 * for the browser test of a new entry made from its title alone: the draft is
 * saved with its required summary still empty, and only publishing asks for
 * it.
 */
import { blocks } from "@nextlyhq/plugin-page-builder";
import { defineCollection, text } from "nextly/config";

export const SummaryStories = defineCollection({
  slug: "summary-stories",
  labels: { singular: "Summary story", plural: "Summary stories" },
  status: true,
  fields: [
    text({ name: "title", label: "Title" }),
    text({ name: "summary", label: "Summary", required: true }),
    blocks({ name: "content", label: "Content" }),
  ],
});
