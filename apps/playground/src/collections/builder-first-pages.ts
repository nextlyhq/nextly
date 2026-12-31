/**
 * Builder-first pages — an e2e fixture, registered only when
 * `NEXTLY_E2E_STYLE_FIXTURE=1`.
 *
 * It exists for the browser tests of where an entry opens: a collection with
 * its Page Builder field after an excerpt, not first, and saying nothing
 * about where its entries open. Every link to one of its entries opens the
 * builder all the same, as the field's view opens first wherever the field
 * sits, except for a reader who may not update it and for an entry opened in
 * a language other than the default, and the form keeps its own address.
 * Localized, so the language case has a second language to open; with drafts,
 * so its saves reach the dashboard's Continue card.
 */
import { blocks } from "@nextlyhq/plugin-page-builder";
import { defineCollection, text, textarea } from "nextly/config";

export const BuilderFirstPages = defineCollection({
  slug: "builder-first-pages",
  labels: { singular: "Builder-first page", plural: "Builder-first pages" },
  localized: true,
  status: true,
  fields: [
    text({ name: "title", label: "Title", required: true, localized: true }),
    textarea({ name: "excerpt", label: "Excerpt", localized: true }),
    blocks({ name: "sections", label: "Sections" }),
  ],
});
